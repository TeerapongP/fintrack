import {
  browserStorageEvents, createCloudPersister, createLocalPersister, LOCAL_KEY, parseLocalState, readLocalRaw,
  type CloudDeps, type LocalStorageLike, type StorageChange,
} from "../data/persist-storage";
import type { CloudBoot } from "../data/boot";
import { bangkokToday } from "../domain/bangkok-time";
import { emptyStateFor, isBlankState } from "../domain/empty-state";
import { validateState } from "../domain/serialization";
import { createFintrackStore, type FintrackStore, type MigrationOffer } from "./store";

type ReadyBoot = Extract<CloudBoot, { kind: "ready" }>;

export interface BrowserDeps {
  storage: () => LocalStorageLike | null;
  subscribeStorage: (listener: (change: StorageChange) => void) => () => void;
}

export const browserDeps: BrowserDeps = {
  storage: () => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  },
  subscribeStorage: browserStorageEvents,
};

const declinedKey = (userId: string) => `fintrack:upload-declined:${userId}`;

function storageUsable(storage: LocalStorageLike | null): boolean {
  if (!storage) return false;
  try {
    storage.getItem(LOCAL_KEY);
    return true;
  } catch {
    return false;
  }
}

export function createLocalStore(deps: BrowserDeps = browserDeps, today?: string, clock?: () => string): FintrackStore {
  const storage = deps.storage();
  const raw = readLocalRaw(storage);
  const initial = parseLocalState(raw) ?? emptyStateFor(today ?? (clock ?? bangkokToday)());
  return createFintrackStore(
    initial,
    (setStatus) =>
      createLocalPersister({ storage, initialRaw: raw, setStatus, subscribeStorage: deps.subscribeStorage }),
    { backend: "local", persistenceOk: storageUsable(storage), syncStatus: "local", today, clock },
  );
}

export function createCloudStore(
  boot: ReadyBoot,
  deps: BrowserDeps = browserDeps,
  cloudDeps: Partial<Omit<CloudDeps, "setStatus">> = {},
  firstRenderToday?: string,
  clock?: () => string,
): FintrackStore {
  const liveToday = firstRenderToday ?? (clock ?? bangkokToday)();
  const initial = boot.state ?? emptyStateFor(liveToday);
  const currentMonth = liveToday.slice(0, 7);
  const cloudHasData = boot.state !== null && !isBlankState(boot.state, currentMonth);
  let migration: MigrationOffer | undefined;
  let migrationNotice: string | null = null;

  const storage = deps.storage();
  const raw = readLocalRaw(storage);
  const local = parseLocalState(raw);
  let invalidLocalRaw: string | null = null;
  if (storage && raw && !local) {
    invalidLocalRaw = raw;
    migrationNotice = "ข้อมูลในเครื่องนี้อ่านไม่ได้จึงนำขึ้นบัญชีไม่ได้ ข้อมูลในเครื่องยังไม่ถูกแตะต้อง";
  } else if (storage && local && !isBlankState(local, currentMonth)) {
    const declined = readLocalRaw(storage, declinedKey(boot.userId)) !== null;
    const checked = validateState(local);
    if (checked.ok) {
      migration = {
        state: checked.state,
        cloudHasData,
        declined,
        clearLocal: () => {
          try {
            storage.removeItem(LOCAL_KEY);
            storage.removeItem(declinedKey(boot.userId));
          } catch {
          }
        },
        markDeclined: () => {
          try {
            storage.setItem(declinedKey(boot.userId), "1");
          } catch {
          }
        },
        clearDeclined: () => {
          try {
            storage.removeItem(declinedKey(boot.userId));
          } catch {
          }
        },
      };
    } else {
      invalidLocalRaw = raw;
      migrationNotice = `ข้อมูลในเครื่องนี้นำขึ้นบัญชีไม่ได้ (${checked.error}) ข้อมูลในเครื่องยังไม่ถูกแตะต้อง`;
    }
  }

  return createFintrackStore(
    initial,
    (setStatus, onSaved) => createCloudPersister(boot.userId, boot.state, { ...cloudDeps, setStatus, onSaved }),
    {
      backend: "cloud", persistenceOk: true, syncStatus: "saved", migration, firstRenderToday, clock, invalidLocalRaw,
      rereadInvalidLocalRaw: () => readLocalRaw(deps.storage()),
      migrationNotice: [migrationNotice, ...(boot.notes ?? [])].filter(Boolean).join(" ") || null,
    },
  );
}
