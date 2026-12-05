/** Persistence is optional. Runtime resources and credentials never enter repositories. */
import { isEmptyFailure } from '../storage/job-summary';
export type StoreName = "projects" | "jobs";
export interface Repository {
  put(store: StoreName, value: any): Promise<void>;
  list<T = any>(store: StoreName): Promise<T[]>;
  summaries(
    store: StoreName,
  ): Promise<{ id: string; created: number; status?: string }[]>;
  remove(store: StoreName, id: string): Promise<void>;
}
export class MemoryRepository implements Repository {
  private stores = {
    projects: new Map<string, any>(),
    jobs: new Map<string, any>(),
  };
  async put(store: StoreName, value: any) {
    this.stores[store].set(value.id, structuredClone(value));
  }
  get<T>(store: StoreName, id: string): T | undefined {
    return structuredClone(this.stores[store].get(id));
  }
  async list<T = any>(store: StoreName): Promise<T[]> {
    return [...this.stores[store].values()]
      .sort((a, b) => b.created - a.created)
      .map((v) => structuredClone(v));
  }
  pick<T>(store: StoreName, id: string, project: (value: any) => T): T | undefined {
    const value = this.stores[store].get(id);
    return value === undefined ? undefined : structuredClone(project(value));
  }
  select<T>(store: StoreName, project: (value: any) => T): T[] {
    return Array.from(this.stores[store].values(), project);
  }
  async summaries(store: StoreName) {
    return [...this.stores[store].values()].map(({ id, created, status }) => ({
      id,
      created,
      status,
    }));
  }
  async remove(store: StoreName, id: string) {
    this.stores[store].delete(id);
  }
  removeEmptyFailure(id: string): boolean {
    // Keep the predicate and deletion synchronous: an awaited disk operation
    // must not let trimming delete a newer session image from its old snapshot.
    if (!isEmptyFailure(this.stores.jobs.get(id))) return false;
    return this.stores.jobs.delete(id);
  }
}
