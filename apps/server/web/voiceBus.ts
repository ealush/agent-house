// Dictation and Read Aloud keep out of each other's way, as the app's do: starting to dictate stops
// what's being read, and reading won't start while dictation listens. A module of nothing else, so the
// reader (loaded with the session's surface) needn't import dictation (in the entry) to reach it.
let listening = 0;
export const voiceBus = {
  /** Read Aloud's stop, once it's loaded. */
  stopReading: () => {},
  listening: () => listening > 0,
  /** Dictation started (+1) or stopped (-1) listening. */
  listen(delta: 1 | -1) {
    listening += delta;
  },
};
