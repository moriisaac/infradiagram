import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Visi, createVisi } from "visi-react";

const visi = createVisi({
  figure: "lantern",
  restingMood: "calm",
  expressiveness: 0.8,
});

let setLookTarget = () => {};

function Face() {
  const [target, setTarget] = useState(null);
  setLookTarget = setTarget;
  return (
    <Visi
      visi={visi}
      target={target}
      framing="bust"
      style={{ width: "100%", height: "100%" }}
      label="infradiagram"
    />
  );
}

const mount = document.getElementById("face");
if (mount) {
  createRoot(mount).render(<Face />);
}

window.infradiagramFace = {
  idle() {
    visi.idle();
    visi.feel(null);
    setLookTarget(null);
  },
  listen() {
    visi.listen();
    visi.feel("curious", { hold: 2 });
  },
  work() {
    visi.work();
    visi.feel("curious");
  },
  ok() {
    visi.idle();
    visi.feel("delighted", { hold: 2.4 });
  },
  fail() {
    visi.idle();
    visi.feel("unsure", { hold: 3 });
  },
  lookAt(element) {
    setLookTarget(element ? { current: element } : null);
  },
};
