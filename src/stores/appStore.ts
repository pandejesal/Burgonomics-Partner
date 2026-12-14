import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { normalizeBranchTargetId } from '@/utils/branchScope';

interface AppState {
  selectedCity: string;
  setSelectedCity: (city: string) => void;
  selectedBranchId: string | null;
  setSelectedBranchId: (id: string | null) => void;
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
}

type PersistedAppState = Pick<AppState, 'selectedCity' | 'selectedBranchId'>;

export const useAppStore = create<AppState>()(
  persist<AppState, [], [], PersistedAppState>(
    (set) => ({
      selectedCity: 'all',
      setSelectedCity: (city) => set({ selectedCity: city }),
      selectedBranchId: null,
      // `'all'` is an aggregate VIEW, never a branch target: null is the
      // aggregate. Anything that writes (86, stock push, walk-in booking)
      // reads `selectedBranchId`, so the sentinel must never be stored here.
      setSelectedBranchId: (id) =>
        set({ selectedBranchId: normalizeBranchTargetId(id) }),
      sidebarOpen: false,
      toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
      setSidebarOpen: (open) => set({ sidebarOpen: open }),
    }),
    {
      name: 'burgonomics-partner-app-storage',
      version: 1,
      // Older builds persisted the dashboard's 'all' sentinel verbatim. On
      // rehydrate it must not survive as a branch target.
      migrate: (persistedState) => {
        const state = (persistedState ?? {}) as Partial<PersistedAppState>;
        return {
          selectedCity: typeof state.selectedCity === 'string' ? state.selectedCity : 'all',
          selectedBranchId: normalizeBranchTargetId(state.selectedBranchId),
        };
      },
      // Defence in depth: also clamp on every merge, so a hand-edited
      // localStorage entry at the CURRENT version cannot smuggle 'all' (or a
      // foreign blank id) back in as a write target.
      merge: (persistedState, currentState) => {
        const state = (persistedState ?? {}) as Partial<PersistedAppState>;
        return {
          ...currentState,
          selectedCity:
            typeof state.selectedCity === 'string' ? state.selectedCity : currentState.selectedCity,
          selectedBranchId: normalizeBranchTargetId(state.selectedBranchId),
        };
      },
      partialize: (state) => ({
        selectedCity: state.selectedCity,
        selectedBranchId: state.selectedBranchId,
      }),
    }
  )
);
