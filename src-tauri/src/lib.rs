use std::sync::Mutex;

use serde::Serialize;

use caelum_core::{
    check_snapshot_schema, create_sandbox_snapshot, GameEngine, GameIntent, GameSnapshot,
    GameplayUpdateResult, PresentationUpdate, RoadMutationPreviewRequest,
    RoadMutationPreviewResponse, RoutePreviewRequest, RoutePreviewResponse, SandboxCreationError,
    SandboxCreationRequest, SandboxResetError, SnapshotLoadError,
};
use tauri::State;

mod city_store;

/// The managed engine paired with a monotonic runtime epoch.
///
/// The epoch is the cross-reload ownership authority: every
/// `game_begin_runtime` call increments it and returns the new value plus the
/// current presentation update from the same critical section. A webview reload
/// destroys the JavaScript runtime while this Rust process and its engine stay
/// alive, so stale mutating commands are rejected before they can commit.
struct OwnedEngine {
    engine: GameEngine,
    runtime_epoch: u64,
}

type EngineState = Mutex<OwnedEngine>;

#[derive(Debug, Serialize)]
struct StaleRuntimeEpoch {
    code: &'static str,
    context: StaleRuntimeEpochContext,
}

#[derive(Debug, Serialize)]
struct StaleRuntimeEpochContext {
    expected: u64,
    actual: u64,
}

const STALE_RUNTIME_EPOCH_CODE: &str = "staleRuntimeEpoch";

fn stale_runtime_epoch(expected: u64, actual: u64) -> StaleRuntimeEpoch {
    StaleRuntimeEpoch {
        code: STALE_RUNTIME_EPOCH_CODE,
        context: StaleRuntimeEpochContext { expected, actual },
    }
}

/// Wire-format error for commands whose domain failure is a typed value.
#[derive(Serialize)]
#[serde(untagged)]
enum TauriCommandError<E> {
    StaleEpoch(StaleRuntimeEpoch),
    Domain(E),
    Host(String),
}

/// Gameplay rejections travel inside `GameplayUpdateResult`; this covers only host
/// failures and stale runtime epochs.
#[derive(Serialize)]
#[serde(untagged)]
enum GameplayCommandError {
    StaleEpoch(StaleRuntimeEpoch),
    Host(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BeginRuntimeResponse {
    runtime_epoch: u64,
    update: PresentationUpdate,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "code",
    content = "context",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum SnapshotCommandError {
    UnsupportedSchema { expected: u16, actual: u16 },
    InvalidSnapshot(String),
    HostFailure(String),
}

impl From<SnapshotLoadError> for SnapshotCommandError {
    fn from(error: SnapshotLoadError) -> Self {
        match error {
            SnapshotLoadError::UnsupportedSchema { expected, actual } => {
                Self::UnsupportedSchema { expected, actual }
            }
            SnapshotLoadError::InvalidSnapshot(diagnostic) => Self::InvalidSnapshot(diagnostic),
        }
    }
}

/// Reject a snapshot command whose issuing runtime has been superseded. Shared
/// by `game_snapshot_for_save` and `restore_snapshot_with`; both classify a
/// stale epoch as `HostFailure` (the engine is unchanged, so the outcome is
/// ambiguous rather than a definitive load failure).
fn ensure_snapshot_runtime_epoch(
    owned_epoch: u64,
    runtime_epoch: u64,
) -> Result<(), SnapshotCommandError> {
    if owned_epoch != runtime_epoch {
        return Err(SnapshotCommandError::HostFailure(format!(
            "stale runtime epoch: expected {owned_epoch}, actual {runtime_epoch}"
        )));
    }
    Ok(())
}

fn decode_snapshot(value: serde_json::Value) -> Result<GameSnapshot, SnapshotCommandError> {
    check_snapshot_schema(&value).map_err(SnapshotCommandError::from)?;
    serde_json::from_value(value)
        .map_err(|error| SnapshotCommandError::InvalidSnapshot(error.to_string()))
}

fn restore_snapshot_with(
    state: &EngineState,
    snapshot: serde_json::Value,
    runtime_epoch: u64,
) -> Result<serde_json::Value, SnapshotCommandError> {
    let snapshot = decode_snapshot(snapshot)?;
    let candidate = GameEngine::from_snapshot(snapshot).map_err(SnapshotCommandError::from)?;
    let encoded = serde_json::to_value(candidate.presentation())
        .map_err(|error| SnapshotCommandError::HostFailure(error.to_string()))?;
    let mut owned = state
        .lock()
        .map_err(|error| SnapshotCommandError::HostFailure(error.to_string()))?;
    ensure_snapshot_runtime_epoch(owned.runtime_epoch, runtime_epoch)?;
    owned.engine = candidate;
    Ok(encoded)
}

#[tauri::command]
fn game_presentation(state: State<'_, EngineState>) -> Result<PresentationUpdate, String> {
    let owned = state.lock().map_err(|error| error.to_string())?;
    Ok(owned.engine.presentation())
}

#[tauri::command]
fn game_begin_runtime(state: State<'_, EngineState>) -> Result<BeginRuntimeResponse, String> {
    let mut owned = state.lock().map_err(|error| error.to_string())?;
    owned.runtime_epoch += 1;
    let epoch = owned.runtime_epoch;
    let update = owned.engine.presentation();
    Ok(BeginRuntimeResponse {
        runtime_epoch: epoch,
        update,
    })
}

#[tauri::command]
fn game_dispatch(
    state: State<'_, EngineState>,
    intent: GameIntent,
    runtime_epoch: u64,
) -> Result<GameplayUpdateResult, GameplayCommandError> {
    let mut owned = state
        .lock()
        .map_err(|error| GameplayCommandError::Host(error.to_string()))?;
    if owned.runtime_epoch != runtime_epoch {
        return Err(GameplayCommandError::StaleEpoch(stale_runtime_epoch(
            owned.runtime_epoch,
            runtime_epoch,
        )));
    }
    Ok(owned.engine.dispatch(intent))
}

#[tauri::command]
fn game_tick(
    state: State<'_, EngineState>,
    delta_seconds: f64,
    runtime_epoch: u64,
) -> Result<GameplayUpdateResult, GameplayCommandError> {
    let mut owned = state
        .lock()
        .map_err(|error| GameplayCommandError::Host(error.to_string()))?;
    if owned.runtime_epoch != runtime_epoch {
        return Err(GameplayCommandError::StaleEpoch(stale_runtime_epoch(
            owned.runtime_epoch,
            runtime_epoch,
        )));
    }
    Ok(owned.engine.tick(delta_seconds))
}

#[tauri::command]
fn game_build_sandbox_snapshot(
    request: SandboxCreationRequest,
) -> Result<GameSnapshot, SandboxCreationError> {
    create_sandbox_snapshot(request)
}

#[tauri::command]
fn game_reset(
    state: State<'_, EngineState>,
    runtime_epoch: u64,
) -> Result<PresentationUpdate, TauriCommandError<SandboxResetError>> {
    let mut owned = state
        .lock()
        .map_err(|error| TauriCommandError::Host(error.to_string()))?;
    if owned.runtime_epoch != runtime_epoch {
        return Err(TauriCommandError::StaleEpoch(stale_runtime_epoch(
            owned.runtime_epoch,
            runtime_epoch,
        )));
    }
    owned.engine.reset().map_err(TauriCommandError::Domain)
}

#[tauri::command]
fn game_snapshot_for_save(
    state: State<'_, EngineState>,
    runtime_epoch: u64,
) -> Result<serde_json::Value, SnapshotCommandError> {
    let mut owned = state
        .lock()
        .map_err(|error| SnapshotCommandError::HostFailure(error.to_string()))?;
    ensure_snapshot_runtime_epoch(owned.runtime_epoch, runtime_epoch)?;
    serde_json::to_value(owned.engine.snapshot_for_save())
        .map_err(|error| SnapshotCommandError::HostFailure(error.to_string()))
}

#[tauri::command]
fn game_restore_snapshot(
    state: State<'_, EngineState>,
    snapshot: serde_json::Value,
    runtime_epoch: u64,
) -> Result<serde_json::Value, SnapshotCommandError> {
    restore_snapshot_with(&state, snapshot, runtime_epoch)
}

#[tauri::command]
fn game_preview_route(
    state: State<'_, EngineState>,
    request: RoutePreviewRequest,
) -> Result<RoutePreviewResponse, String> {
    let owned = state.lock().map_err(|error| error.to_string())?;
    Ok(owned.engine.preview_route(request))
}

#[tauri::command]
fn game_preview_road_mutation(
    state: State<'_, EngineState>,
    request: RoadMutationPreviewRequest,
) -> Result<RoadMutationPreviewResponse, String> {
    let owned = state.lock().map_err(|error| error.to_string())?;
    Ok(owned.engine.preview_road_mutation(request))
}

fn with_commands<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        game_presentation,
        game_begin_runtime,
        game_dispatch,
        game_tick,
        game_build_sandbox_snapshot,
        game_reset,
        game_snapshot_for_save,
        game_restore_snapshot,
        game_preview_route,
        game_preview_road_mutation,
        city_store::city_store_list,
        city_store::city_store_read,
        city_store::city_store_create,
        city_store::city_store_update,
        city_store::city_store_rename,
        city_store::city_store_delete,
    ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().manage(Mutex::new(OwnedEngine {
        engine: GameEngine::new(),
        runtime_epoch: 0,
    }));

    #[cfg(feature = "mcp-bridge")]
    let builder = builder.plugin(
        tauri_plugin_mcp_bridge::Builder::new()
            .bind_address("127.0.0.1")
            .build(),
    );

    with_commands(builder)
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use caelum_core::{canonical_default_request, create_sandbox_snapshot};
    use serde_json::{json, Value};
    use tauri::Manager;
    use tauri::{ipc::InvokeBody, test::MockRuntime, webview::InvokeRequest};

    fn invoke_command(
        webview: &tauri::WebviewWindow<MockRuntime>,
        command: &str,
        body: Value,
    ) -> Result<Value, Value> {
        tauri::test::get_ipc_response(
            webview,
            InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(any(windows, target_os = "android")) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .expect("valid Tauri URL"),
                body: InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<Value>().expect("JSON response"))
    }

    #[test]
    fn sandbox_build_is_pure() {
        let request = canonical_default_request();
        let expected = create_sandbox_snapshot(request.clone()).expect("default request");
        let actual = game_build_sandbox_snapshot(request).expect("default request");
        assert_eq!(actual, expected);
    }

    #[test]
    fn invalid_restore_preserves_the_managed_engine() {
        // Independent engines over the deterministic default sandbox: one is
        // the managed state, the other produces the comparison snapshot.
        let engine = GameEngine::new();
        let state = Mutex::new(OwnedEngine {
            engine: GameEngine::new(),
            runtime_epoch: 0,
        });
        let mut candidate = engine.snapshot();
        candidate.map.tiles.pop();

        let result = restore_snapshot_with(
            &state,
            serde_json::to_value(candidate).expect("candidate serializes"),
            0,
        );

        assert!(matches!(
            result,
            Err(SnapshotCommandError::InvalidSnapshot(_))
        ));
        assert_eq!(
            state.lock().expect("state lock").engine.snapshot(),
            engine.snapshot()
        );
    }

    #[test]
    fn stale_restore_does_not_replace_the_managed_engine() {
        let engine = GameEngine::new();
        let state = Mutex::new(OwnedEngine {
            engine: GameEngine::new(),
            runtime_epoch: 2,
        });

        let result = restore_snapshot_with(
            &state,
            serde_json::to_value(engine.snapshot()).expect("snapshot serializes"),
            1,
        );

        assert!(matches!(result, Err(SnapshotCommandError::HostFailure(_))));
        assert_eq!(
            state.lock().expect("state lock").engine.snapshot(),
            engine.snapshot()
        );
    }

    #[test]
    fn command_happy_path_dispatches_ticks_saves_and_restores() {
        let app = tauri::test::mock_app();
        assert!(app.manage(Mutex::new(OwnedEngine {
            engine: GameEngine::new(),
            runtime_epoch: 0,
        })));
        let state = app.state::<EngineState>();
        let session = game_begin_runtime(state.clone()).expect("runtime begins");

        let dispatched = game_dispatch(
            state.clone(),
            GameIntent::SetPaused { paused: false },
            session.runtime_epoch,
        )
        .unwrap_or_else(|_| panic!("dispatch succeeds"));
        assert!(dispatched.applied);

        let ticked = game_tick(state.clone(), 1.0, session.runtime_epoch)
            .unwrap_or_else(|_| panic!("tick succeeds"));
        assert!(ticked.update.frame.time > dispatched.update.frame.time);

        let saved = game_snapshot_for_save(state.clone(), session.runtime_epoch)
            .expect("save capture succeeds");
        let restored = game_restore_snapshot(state, saved.clone(), session.runtime_epoch)
            .expect("valid restore succeeds");

        assert_eq!(restored["frame"]["budget"], saved["budget"]);
        assert!(!restored["scene"].is_null());
    }

    #[test]
    fn production_city_store_handler_round_trips_ipc() {
        let temp = tempfile::tempdir().expect("temp dir");
        let root = temp.path().join("cities");
        let app = with_commands(tauri::test::mock_builder())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app builds");
        assert!(app.manage(city_store::TestCityStoreRoot(root.clone())));
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("mock webview builds");

        let record = json!({
            "city": {
                "id": "city-ipc",
                "name": "IPC City",
                "createdAt": "2026-08-11T18:00:00.000Z",
                "templateId": "crossroads",
                "chapter": null
            },
            "savedAt": "2026-08-11T19:00:00.000Z",
            "snapshot": { "revision": 1 }
        });
        assert_eq!(
            invoke_command(&webview, "city_store_create", json!({ "record": record }))
                .expect("create IPC succeeds"),
            json!({
                "id": "city-ipc",
                "name": "IPC City",
                "createdAt": "2026-08-11T18:00:00.000Z",
                "savedAt": "2026-08-11T19:00:00.000Z",
                "templateId": "crossroads",
                "chapter": null
            })
        );

        invoke_command(
            &webview,
            "city_store_update",
            json!({
                "id": "city-ipc",
                "update": {
                    "savedAt": "2026-08-11T20:00:00.000Z",
                    "snapshot": { "revision": 2 },
                    "chapter": null
                }
            }),
        )
        .expect("update IPC succeeds");

        let listed =
            invoke_command(&webview, "city_store_list", json!({})).expect("list IPC succeeds");
        assert_eq!(listed.as_array().expect("summary array").len(), 1);
        let loaded = invoke_command(&webview, "city_store_read", json!({ "id": "city-ipc" }))
            .expect("read IPC succeeds");
        assert_eq!(loaded["savedAt"], "2026-08-11T20:00:00.000Z");
        assert_eq!(loaded["snapshot"], json!({ "revision": 2 }));
        assert!(root.join("city-636974792d697063.json").is_file());

        assert_eq!(
            invoke_command(&webview, "city_store_read", json!({ "id": "missing" })),
            Err(json!({ "code": "notFound" }))
        );
    }

    #[test]
    fn left_side_sandbox_round_trips_the_full_ipc_path() {
        let temp = tempfile::tempdir().expect("temp dir");
        let app = with_commands(tauri::test::mock_builder())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app builds");
        assert!(app.manage(Mutex::new(OwnedEngine {
            engine: GameEngine::new(),
            runtime_epoch: 0,
        })));
        assert!(app.manage(city_store::TestCityStoreRoot(temp.path().join("cities"))));
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("mock webview builds");

        let built = invoke_command(
            &webview,
            "game_build_sandbox_snapshot",
            json!({ "request": {
                "kind": "sandbox",
                "templateId": "crossroads",
                "mapSize": "small",
                "drivingSide": "left",
                "economyPreset": "standard",
                "startingCapital": 120_000,
                "demandMultiplier": 1
            } }),
        )
        .expect("sandbox build IPC succeeds");
        assert_eq!(built["map"]["drivingSide"], "left");

        invoke_command(
            &webview,
            "city_store_create",
            json!({ "record": {
                "city": {
                    "id": "city-left",
                    "name": "Left City",
                    "createdAt": "2026-12-28T10:00:00.000Z",
                    "templateId": "crossroads",
                    "chapter": null
                },
                "savedAt": "2026-12-28T10:00:00.000Z",
                "snapshot": built
            } }),
        )
        .expect("city store create IPC succeeds");
        let loaded = invoke_command(&webview, "city_store_read", json!({ "id": "city-left" }))
            .expect("city store read IPC succeeds");
        assert_eq!(loaded["snapshot"]["map"]["drivingSide"], "left");

        let restored = invoke_command(
            &webview,
            "game_restore_snapshot",
            json!({
                "snapshot": loaded["snapshot"],
                "runtimeEpoch": 0,
            }),
        )
        .expect("restore IPC succeeds");
        assert_eq!(restored["scene"]["map"]["drivingSide"], "left");

        // CAELUM-70: the restored scene carries the left-side lane arrows.
        // The west arm's north-row lane runs east here; the right-side
        // Crossroads runs it west. Tile 14,8 is a junction tile (no arrow),
        // so the check reads the lane further out on the same arm.
        let tiles = restored["scene"]["map"]["tiles"]
            .as_array()
            .expect("restored scene carries the map tiles");
        let west_arm_lane = tiles
            .iter()
            .find(|tile| tile["x"] == 12 && tile["y"] == 8)
            .expect("Crossroads tile 12,8 in the restored scene");
        assert_eq!(west_arm_lane["oneWay"], "east");
    }

    #[test]
    fn chapter_mark_and_restore_round_trip_through_ipc() {
        let temp = tempfile::tempdir().expect("temp dir");
        let app = with_commands(tauri::test::mock_builder())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app builds");
        assert!(app.manage(Mutex::new(OwnedEngine {
            engine: GameEngine::new(),
            runtime_epoch: 0,
        })));
        assert!(app.manage(city_store::TestCityStoreRoot(temp.path().join("cities"))));
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("mock webview builds");

        let built = invoke_command(
            &webview,
            "game_build_sandbox_snapshot",
            json!({ "request": { "kind": "chapter", "chapterId": "westEnd" } }),
        )
        .expect("chapter build IPC succeeds");
        assert_eq!(built["schemaVersion"], 23);
        assert_eq!(built["chapter"]["id"], "westEnd");

        let mark = json!({ "id": "westEnd", "finished": false });
        let created = invoke_command(
            &webview,
            "city_store_create",
            json!({ "record": {
                "city": {
                    "id": "city-chapter",
                    "name": "West End",
                    "createdAt": "2026-12-31T10:00:00.000Z",
                    "templateId": "westEnd",
                    "chapter": mark
                },
                "savedAt": "2026-12-31T10:00:00.000Z",
                "snapshot": built
            } }),
        )
        .expect("chapter create IPC succeeds");
        assert_eq!(created["chapter"], mark);

        let listed =
            invoke_command(&webview, "city_store_list", json!({})).expect("list IPC succeeds");
        let listed = listed.as_array().expect("summary array");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["chapter"], mark);

        let mut finished_snapshot = built.clone();
        finished_snapshot["chapter"]["metGoals"] = json!([true, true, true]);
        let finished = json!({ "id": "westEnd", "finished": true });
        let updated = invoke_command(
            &webview,
            "city_store_update",
            json!({
                "id": "city-chapter",
                "update": {
                    "savedAt": "2026-12-31T11:00:00.000Z",
                    "snapshot": finished_snapshot,
                    "chapter": finished
                }
            }),
        )
        .expect("chapter update IPC succeeds");
        assert_eq!(updated["chapter"], finished);

        let loaded = invoke_command(&webview, "city_store_read", json!({ "id": "city-chapter" }))
            .expect("chapter read IPC succeeds");
        assert_eq!(loaded["city"]["chapter"], finished);
        assert_eq!(
            loaded["snapshot"]["chapter"]["metGoals"],
            json!([true, true, true])
        );

        let restored = invoke_command(
            &webview,
            "game_restore_snapshot",
            json!({
                "snapshot": loaded["snapshot"],
                "runtimeEpoch": 0,
            }),
        )
        .expect("chapter restore IPC succeeds");
        assert_eq!(restored["frame"]["chapter"]["id"], "westEnd");
        assert_eq!(restored["frame"]["chapter"]["finished"], true);
    }
}
