import type { StoredScore } from "./types";

const DATABASE_NAME = "openscoreturn-library";
const DATABASE_VERSION = 1;
const SCORE_STORE = "scores";

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("本地数据库操作失败。"));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(SCORE_STORE)) {
        database.createObjectStore(SCORE_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开本地乐谱库。"));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(SCORE_STORE, mode);
    const transactionDone = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("本地写入失败。"));
      transaction.onabort = () => reject(transaction.error ?? new Error("本地写入被中止。"));
    });
    const result = await requestResult(operation(transaction.objectStore(SCORE_STORE)));
    await transactionDone;
    return result;
  } finally {
    database.close();
  }
}

export async function listScores(): Promise<StoredScore[]> {
  const scores = await withStore("readonly", (store) => store.getAll());
  return (scores as StoredScore[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveScore(score: StoredScore): Promise<void> {
  await withStore("readwrite", (store) => store.put(score));
}

export async function removeScore(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id));
}
