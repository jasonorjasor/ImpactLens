const SEEN = 'impactlens-tutorial'

/** True when this browser has shown the tutorial, or cannot remember that it did. */
export function hasSeenTutorial() {
  try { return Boolean(localStorage.getItem(SEEN)) } catch { return true }
}

export function rememberTutorial() {
  try { localStorage.setItem(SEEN, 'seen') } catch { /* storage is blocked */ }
}

/** The steps for one map. A step with `doIt` moves on when the reader does it, or asks to be shown. */
export function tutorialSteps(hasTest) {
  return [
    { id: 'start', text: 'Start at the black circle. This is the code that changed.' },
    { id: 'pick', text: 'Follow a color to a big circle. That is something people do in the app. Pick one.', doIt: true },
    { id: 'why', text: 'Now only its route is lit. Each step here says why it needs the one before it, with the line of code.' },
    { id: 'break', text: 'What if the change has a mistake? Press “What if it breaks?”', doIt: true },
    { id: 'could', text: 'These things could stop working. It is a warning, not proof.' },
    ...(hasTest ? [{ id: 'test', text: 'So run this test first. The reason is below its name. A test is code that checks the app still works.' }] : []),
  ]
}
