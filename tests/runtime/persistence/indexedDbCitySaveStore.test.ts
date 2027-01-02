import { indexedDB as fakeIndexedDB } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { createIndexedDbCitySaveStore } from "../../../src/persistence/indexedDbCitySaveStore";
import { createWasmBackend } from "../../../src/runtime/backend/wasmBackend";
import { record as citySaveRecord } from "../../fixtures/citySave";
import {
  defineCitySaveStoreContract,
  expectCitySaveStoreOk,
  makeCitySaveRecord,
} from "./citySaveStoreContract";

let databaseSequence = 0;

function nextDatabaseName(): string {
  databaseSequence += 1;
  return `caelum-indexeddb-test-${databaseSequence}`;
}

function createStore(databaseName = nextDatabaseName()) {
  return createIndexedDbCitySaveStore({
    indexedDB: fakeIndexedDB,
    databaseName,
  });
}

const summary = {
  id: "city-1",
  name: "First",
  createdAt: "2026-08-01T10:00:00.000Z",
  templateId: "crossroads" as const,
  savedAt: "2026-08-01T10:00:00.000Z",
  chapter: null,
};

defineCitySaveStoreContract("IndexedDbCitySaveStore", () => createStore());

describe("IndexedDbCitySaveStore persistence", () => {
  it("uses a fresh v18 namespace instead of reading the prior v17 database", async () => {
    // A v17-era record (schema v22) must stay unread and untouched.
    const legacyRecord = {
      city: {
        id: summary.id,
        name: summary.name,
        createdAt: summary.createdAt,
        templateId: summary.templateId,
      },
      savedAt: summary.savedAt,
      snapshot: { schemaVersion: 22 },
    };
    const legacyRequest = fakeIndexedDB.open("caelum-city-saves-v17", 17);
    const legacyDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      legacyRequest.onupgradeneeded = () => {
        legacyRequest.result.createObjectStore("cities");
      };
      legacyRequest.onsuccess = () => resolve(legacyRequest.result);
      legacyRequest.onerror = () => reject(legacyRequest.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = legacyDatabase.transaction("cities", "readwrite");
      transaction.objectStore("cities").add(legacyRecord, summary.id);
      transaction.oncomplete = () => {
        legacyDatabase.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    });

    const store = createIndexedDbCitySaveStore({ indexedDB: fakeIndexedDB });
    expect(await expectCitySaveStoreOk(store.listCities())).toEqual([]);

    // The default adapter opened the v18 database at version 18 (literal
    // values, so a constant regression on either side fails here).
    expect(await fakeIndexedDB.databases()).toContainEqual({
      name: "caelum-city-saves-v18",
      version: 18,
    });

    // The legacy v17 record is still present in its own database.
    const legacyReopened = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = fakeIndexedDB.open("caelum-city-saves-v17", 17);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const untouched = await new Promise<unknown>((resolve, reject) => {
      const request = legacyReopened
        .transaction("cities", "readonly")
        .objectStore("cities")
        .get(summary.id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    legacyReopened.close();
    expect(untouched).toEqual(legacyRecord);
  });

  it("reopens a Rust-shaped record through a second adapter instance", async () => {
    const databaseName = nextDatabaseName();
    const saved = citySaveRecord(summary);

    const first = createStore(databaseName);
    await expectCitySaveStoreOk(first.createCity(saved));

    const second = createStore(databaseName);
    expect(await expectCitySaveStoreOk(second.readCity("city-1"))).toEqual(
      saved,
    );
  });

  it("stores and reads a real WASM snapshotForSave payload", async () => {
    const backend = await createWasmBackend();
    const captured = await backend.snapshotForSave();
    expect(captured.ok).toBe(true);
    if (!captured.ok) throw new Error("snapshotForSave failed");

    const store = createStore();
    const saved = citySaveRecord(summary, captured.snapshot);
    await expectCitySaveStoreOk(store.createCity(saved));

    const read = await expectCitySaveStoreOk(store.readCity("city-1"));
    expect(read).toEqual(saved);
  });

  it("aborts an uncloneable update and preserves the previous record", async () => {
    const store = createStore();
    const original = makeCitySaveRecord("city-1", "First");
    await expectCitySaveStoreOk(store.createCity(original));

    const result = await store.updateCity("city-1", {
      savedAt: "2026-08-02T11:00:00.000Z",
      snapshot: { cannotClone: () => 1 },
      chapter: null,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { operation: "updateCity", code: "failed", cityId: "city-1" },
    });
    expect(await expectCitySaveStoreOk(store.readCity("city-1"))).toEqual(
      original,
    );
  });
});
