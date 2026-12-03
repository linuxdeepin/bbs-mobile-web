import { computedAsync } from "@vueuse/core";
import type { Ref } from "vue";

export function usePagedList<T>(load: () => Promise<T>, loading: Ref<boolean>) {
  return computedAsync<T | undefined>(async () => {
    try {
      return await load();
    } catch (error) {
      console.warn("加载分页数据失败", error);
      return undefined;
    }
  }, undefined, { evaluating: loading, shallow: false });
}
