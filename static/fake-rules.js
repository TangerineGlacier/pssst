// Temporary stand-in until Sreevatsan's real rules.js is swapped in at 12:00.
// Swapping in the real rules.js is a one-line <script> change in index.html.
window.decide = function decide(toolCall, state) {
  return {
    level: "stop",
    say: "Your deck says six point two.",
    card: {},
  };
};
