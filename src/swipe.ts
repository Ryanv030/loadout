// A two-finger sideways swipe on the trackpad, read from the run of wheel
// events it makes. One swipe gives one answer, at the moment it has gone far
// enough: 'back' when the page is pushed to the right, 'forward' to the left,
// the way a browser does it. The sideways steps before that answer 'maybe',
// and the sideways rest of that swipe and its glide answer 'held': the page
// should not move with either, least of all the screen the swipe lands on.
// Every other step answers null and is the page's own.
// `pull()` says how far the swipe under way has gone, for the arrow that
// follows the fingers.

export type WheelStep = {
  dx: number;
  dy: number;
  // When it happened, in ms.
  at: number;
  // Something under the pointer can still scroll that way.
  taken: boolean;
};

// A pause this long ends a swipe. The glide after the fingers lift keeps
// sending steps closer together than this, so it never starts a second one.
export const SWIPE_GAP_MS = 150;
// How far sideways counts, in wheel units.
export const SWIPE_FAR = 160;
// How much more sideways than up or down it has to be.
const SIDEWAYS = 3;
// This much up or down first, and it is a scroll.
const SCROLL = 40;

export function swipeReader() {
  let x = 0;
  let y = 0;
  let last = -Infinity;
  // Ruled out, or answered already, until the next pause.
  let over = false;
  let answered = false;
  function step(w: WheelStep): 'back' | 'forward' | 'held' | 'maybe' | null {
    const sideways = Math.abs(w.dx) > Math.abs(w.dy);
    if (w.at - last > SWIPE_GAP_MS) {
      x = 0;
      y = 0;
      over = false;
      answered = false;
    }
    last = w.at;
    if (answered) return sideways ? 'held' : null;
    if (over) return null;
    if (w.taken) {
      over = true;
      return null;
    }
    x += w.dx;
    y += w.dy;
    if (Math.abs(y) >= SCROLL && Math.abs(y) * SIDEWAYS > Math.abs(x)) {
      over = true;
      return null;
    }
    if (Math.abs(x) >= SWIPE_FAR && Math.abs(x) >= Math.abs(y) * SIDEWAYS) {
      answered = true;
      return x < 0 ? 'back' : 'forward';
    }
    return sideways ? 'maybe' : null;
  }
  // From -1 (all the way back) to 1 (all the way forward), as of the last
  // step. 0 once the swipe is ruled out or has answered.
  step.pull = (): number => (over || answered ? 0 : Math.max(-1, Math.min(1, x / SWIPE_FAR)));
  return step;
}
