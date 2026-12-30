// What a swipe on a message still is, by how far the finger has gone since it began: the app's
// SwipeTravel, kept with the conversation that loads later, not in gesture.ts's first load.

/**
 * More travel up or down than sideways: a scroll that began sideways. The swipe lets go, for
 * good, and letting go commits nothing. A finger wavers as it sets off, or goes back to where
 * it began: up to 24 px that says nothing.
 */
export const swipeIsScroll = (sideways: number, upDown: number): boolean => Math.abs(upDown) > Math.max(sideways, 24);
