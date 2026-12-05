(() => {
  const buttons = [...document.querySelectorAll("button[data-wingbeat-view]")];
  function show(view) {
    document.body.dataset.wingbeatView = view;
    document.getElementById("drought-workspace").hidden = view !== "drought";
    document.getElementById("sandbox-workspace").hidden = view !== "sandbox";
    document.getElementById("seed-form").hidden = view !== "sandbox";
    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(button.dataset.wingbeatView === view));
    }
    window.dispatchEvent(new CustomEvent("wingbeat:view", {detail: view}));
  }

  for (const button of buttons) {
    button.addEventListener("click", () => show(button.dataset.wingbeatView));
  }
  show("drought");
})();
