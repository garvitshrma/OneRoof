import { create } from 'zustand'

// What the big area in the middle shows: the project's live site (the default)
// or the canvas of its blocks. The Changes view has its own store (changes.ts).
export type MainView = 'site' | 'canvas'

type ViewUi = { view: MainView; setView: (view: MainView) => void }

export const useView = create<ViewUi>((set) => ({
  view: 'site',
  setView: (view) => set({ view })
}))

export const setMainView = (view: MainView): void => useView.getState().setView(view)
