use caelum_core::model::{
    GameSnapshot, LegFailureReason, Point, RouteLegKind, RouteLegPath, RouteLegStatus,
    ServicePattern, TransitMode,
};
use caelum_core::preview::RoutePreviewRequest;
use caelum_core::{GameEngine, GameIntent, RoadPreset};

fn point(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn blank_grid_engine() -> GameEngine {
    let mut request = caelum_core::canonical_default_request();
    let caelum_core::SandboxCreationRequest::Sandbox { template_id, .. } = &mut request else {
        unreachable!("canonical default request is a sandbox");
    };
    *template_id = "blankGrid".to_string();
    let mut engine = GameEngine::from_sandbox_request(request)
        .expect("blank grid fixture request should remain valid");
    engine.set_budget_for_test(500_000);
    engine
}

fn dispatch(engine: &mut GameEngine, intent: GameIntent) {
    let result = engine.dispatch(intent);
    assert!(result.applied, "fixture dispatch should apply: {result:?}");
}

fn road_line(engine: &mut GameEngine, points: Vec<Point>, preset: RoadPreset) {
    dispatch(engine, GameIntent::LayRoadLine { points, preset });
}

fn ids(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_string()).collect()
}

fn route_legs(snapshot: &GameSnapshot) -> &[RouteLegPath] {
    snapshot
        .transit
        .routes
        .last()
        .expect("fixture route")
        .legs
        .as_slice()
}

fn service_leg<'a>(legs: &'a [RouteLegPath], from: &str, to: &str) -> &'a RouteLegPath {
    legs.iter()
        .find(|leg| {
            leg.kind == RouteLegKind::Service
                && leg.from_waypoint_id == from
                && leg.to_waypoint_id == to
        })
        .unwrap_or_else(|| panic!("missing service leg {from} -> {to}: {legs:?}"))
}

fn two_way_corridor_engine() -> GameEngine {
    let mut engine = blank_grid_engine();
    road_line(
        &mut engine,
        (2..=14).map(|x| point(x, 5)).collect(),
        RoadPreset::TwoWay,
    );
    dispatch(&mut engine, GameIntent::AddBusStop { point: point(2, 4) });
    dispatch(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(10, 4),
        },
    );
    dispatch(
        &mut engine,
        GameIntent::CreateRoute {
            mode: TransitMode::Bus,
            pattern: ServicePattern::Shuttle,
            waypoint_ids: ids(&["stop-001", "stop-002"]),
        },
    );
    for leg in route_legs(&engine.snapshot()) {
        assert_eq!(leg.status, RouteLegStatus::Connected, "fixture legs");
    }
    engine
}

#[test]
fn cut_corridor_reports_road_cut_until_the_gap_is_rebuilt() {
    let mut engine = two_way_corridor_engine();

    dispatch(&mut engine, GameIntent::RemoveAtTile { point: point(6, 5) });
    let cut = engine.snapshot();
    for (from, to) in [("stop-001", "stop-002"), ("stop-002", "stop-001")] {
        let leg = service_leg(route_legs(&cut), from, to);
        assert_eq!(leg.status, RouteLegStatus::NetworkDisconnected);
        assert_eq!(
            leg.failure_reason,
            Some(LegFailureReason::RoadCut),
            "a missing road tile on the historical path is a cut: {leg:?}"
        );
        assert!(leg.current_path.is_none());
        assert!(
            leg.last_valid_path.is_some(),
            "history must survive the cut diagnosis: {leg:?}"
        );
    }

    // No schema change: the derived reason is a wire enum value the save
    // carries, and a restore re-derives it from the map.
    assert_eq!(cut.schema_version, caelum_core::SNAPSHOT_SCHEMA_VERSION);
    assert!(serde_json::to_string(&cut)
        .expect("cut snapshot serializes")
        .contains("\"roadCut\""));
    let mut stale = cut.clone();
    for leg in &mut stale.transit.routes[0].legs {
        leg.failure_reason = Some(LegFailureReason::NetworkDisconnected);
    }
    let restored = GameEngine::from_snapshot(
        serde_json::from_value(serde_json::to_value(&stale).expect("stale snapshot value"))
            .expect("stale snapshot deserializes"),
    )
    .expect("cut save restores");
    let restored_snapshot = restored.snapshot();
    for (from, to) in [("stop-001", "stop-002"), ("stop-002", "stop-001")] {
        let leg = service_leg(route_legs(&restored_snapshot), from, to);
        assert_eq!(leg.failure_reason, Some(LegFailureReason::RoadCut));
    }

    // An existing route edit preview cannot disagree with its commit. Append a
    // stop on the intact side so the edit is a real write that keeps the cut
    // leg's key.
    dispatch(
        &mut engine,
        GameIntent::AddBusStop {
            point: point(14, 4),
        },
    );
    let route = cut.transit.routes.last().expect("fixture route").clone();
    let edited_waypoints = ids(&["stop-001", "stop-002", "stop-003"]);
    let request = RoutePreviewRequest {
        mode: TransitMode::Bus,
        pattern: route.pattern,
        waypoint_ids: edited_waypoints.clone(),
        route_id: Some(route.id.clone()),
        expected_revision: Some(route.revision),
        generation: 7,
    };
    let preview = engine.preview_route(request.clone());
    assert!(preview.rejection.is_none(), "{preview:?}");
    let preview_leg = service_leg(&preview.legs, "stop-001", "stop-002");
    assert_eq!(preview_leg.failure_reason, Some(LegFailureReason::RoadCut));
    assert!(preview_leg.last_valid_path.is_some());
    let committed = engine.dispatch(GameIntent::UpdateRoute {
        route_id: request.route_id.expect("existing route"),
        expected_revision: request.expected_revision.expect("route revision"),
        pattern: request.pattern,
        waypoint_ids: edited_waypoints,
    });
    assert!(committed.rejection.is_none(), "{committed:?}");
    assert!(committed.applied, "the appended stop is a real write");
    let committed_snapshot = engine.snapshot();
    let committed_legs = route_legs(&committed_snapshot);
    assert_eq!(
        committed_snapshot
            .transit
            .routes
            .last()
            .expect("route")
            .stop_ids,
        ids(&["stop-001", "stop-002", "stop-003"])
    );
    assert_eq!(
        service_leg(committed_legs, "stop-001", "stop-002").failure_reason,
        Some(LegFailureReason::RoadCut)
    );
    for preview_leg in preview
        .legs
        .iter()
        .filter(|leg| leg.kind == RouteLegKind::Service)
    {
        let committed_leg = committed_legs
            .iter()
            .find(|leg| leg.key() == preview_leg.key())
            .expect("committed leg");
        assert_eq!(committed_leg.failure_reason, preview_leg.failure_reason);
        assert_eq!(committed_leg.status, preview_leg.status);
    }

    // Rebuilding the missing tile recovers the same line.
    dispatch(&mut engine, GameIntent::LayRoad { point: point(6, 5) });
    let repaired = engine.snapshot();
    for (from, to) in [("stop-001", "stop-002"), ("stop-002", "stop-001")] {
        let leg = service_leg(route_legs(&repaired), from, to);
        assert_eq!(leg.status, RouteLegStatus::Connected, "{leg:?}");
        assert_eq!(leg.failure_reason, None);
        assert!(leg.current_path.is_some());
        assert_eq!(leg.last_valid_path, leg.current_path);
    }
}

#[test]
fn preexisting_one_way_failure_is_not_relabelled_as_a_road_cut() {
    let mut engine = two_way_corridor_engine();
    for x in 2..=14 {
        dispatch(
            &mut engine,
            GameIntent::CycleRoadDirection { point: point(x, 5) },
        );
    }
    dispatch(&mut engine, GameIntent::RemoveAtTile { point: point(6, 5) });

    let snapshot = engine.snapshot();
    let returning = service_leg(route_legs(&snapshot), "stop-002", "stop-001");
    assert_eq!(returning.status, RouteLegStatus::NetworkDisconnected);
    assert_eq!(
        returning.failure_reason,
        Some(LegFailureReason::OneWayNoReturn),
        "the later cut must not replace the pre-existing one-way cause with cut-road advice: {returning:?}"
    );

    dispatch(
        &mut engine,
        GameIntent::LayRoad {
            point: point(20, 5),
        },
    );
    let recomputed = engine.snapshot();
    let returning = service_leg(route_legs(&recomputed), "stop-002", "stop-001");
    assert_eq!(
        returning.failure_reason,
        Some(LegFailureReason::OneWayNoReturn),
        "an unrelated recomputation must preserve the pre-cut one-way diagnosis: {returning:?}"
    );
}

#[test]
fn repairing_one_way_directions_while_cut_restores_road_cut_diagnosis() {
    let mut engine = two_way_corridor_engine();
    // Keep the stop-access tile at x=2 two-way so direction cycling does not
    // replace the route failure with NoRoadAccess; the interior arrows are the
    // directional restriction being repaired.
    for x in 3..=14 {
        dispatch(
            &mut engine,
            GameIntent::CycleRoadDirection { point: point(x, 5) },
        );
    }
    dispatch(&mut engine, GameIntent::RemoveAtTile { point: point(6, 5) });

    for cycle in 0..2 {
        for x in 3..=14 {
            if x == 6 {
                continue;
            }
            dispatch(
                &mut engine,
                GameIntent::CycleRoadDirection { point: point(x, 5) },
            );
        }
        if cycle == 0 {
            let reversed = engine.snapshot();
            let returning = service_leg(route_legs(&reversed), "stop-002", "stop-001");
            assert_eq!(
                returning.failure_reason,
                Some(LegFailureReason::RoadCut),
                "westbound arrows no longer restrict the westbound historical path: {returning:?}"
            );
        }
    }

    let snapshot = engine.snapshot();
    for x in 3..=14 {
        if x == 6 {
            continue;
        }
        let tile = snapshot.map.tile(point(x, 5)).expect("corridor tile");
        assert_eq!(tile.one_way, None, "direction repair completed at {x},5");
    }
    let returning = service_leg(route_legs(&snapshot), "stop-002", "stop-001");
    assert_eq!(returning.status, RouteLegStatus::NetworkDisconnected);
    assert_eq!(
        returning.failure_reason,
        Some(LegFailureReason::RoadCut),
        "once the directional restriction is repaired, the remaining cut is the actionable cause: {returning:?}"
    );
}

#[test]
fn intact_one_way_corridor_keeps_one_way_reason() {
    let mut engine = two_way_corridor_engine();
    for x in 2..=14 {
        dispatch(
            &mut engine,
            GameIntent::CycleRoadDirection { point: point(x, 5) },
        );
    }

    let snapshot = engine.snapshot();
    let outbound = service_leg(route_legs(&snapshot), "stop-001", "stop-002");
    assert_eq!(outbound.status, RouteLegStatus::Connected, "{outbound:?}");
    let returning = service_leg(route_legs(&snapshot), "stop-002", "stop-001");
    assert_eq!(returning.status, RouteLegStatus::NetworkDisconnected);
    assert_eq!(
        returning.failure_reason,
        Some(LegFailureReason::OneWayNoReturn),
        "an intact one-way road is not a cut: {returning:?}"
    );
    assert!(returning.last_valid_path.is_some());
    for x in 2..=14 {
        let tile = snapshot.map.tile(point(x, 5)).expect("corridor tile");
        assert_eq!(tile.kind, "road", "the one-way corridor stays intact");
    }
}

#[test]
fn recovering_stop_road_access_with_corridor_still_cut_reports_road_cut() {
    let mut engine = two_way_corridor_engine();
    // Demolish the road directly serving stop-001 (NoRoadAccess), plus an
    // interior corridor tile, then restore only the stop's road access.
    dispatch(&mut engine, GameIntent::RemoveAtTile { point: point(2, 5) });
    dispatch(&mut engine, GameIntent::RemoveAtTile { point: point(6, 5) });
    let no_access = engine.snapshot();
    assert_eq!(
        service_leg(route_legs(&no_access), "stop-001", "stop-002").failure_reason,
        Some(LegFailureReason::NoRoadAccess)
    );

    dispatch(&mut engine, GameIntent::LayRoad { point: point(2, 5) });
    let cut = engine.snapshot();
    for (from, to) in [("stop-001", "stop-002"), ("stop-002", "stop-001")] {
        let leg = service_leg(route_legs(&cut), from, to);
        assert_eq!(leg.status, RouteLegStatus::NetworkDisconnected);
        assert_eq!(
            leg.failure_reason,
            Some(LegFailureReason::RoadCut),
            "prior NoRoadAccess must not suppress RoadCut once access returns: {leg:?}"
        );
    }
}
