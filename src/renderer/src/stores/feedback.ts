import { create } from 'zustand'

// Is the feedback window open? Opened from Settings and from the quick tab.
export const useFeedback = create<{ open: boolean }>(() => ({ open: false }))
export const openFeedback = (): void => useFeedback.setState({ open: true })
export const closeFeedback = (): void => useFeedback.setState({ open: false })
