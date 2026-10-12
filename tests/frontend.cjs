const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { createRequire } = require("node:module");
const appRequire = createRequire(path.resolve("frontend/package.json"));
const ts = appRequire("typescript");
const dom = new JSDOM(
  '<!doctype html><html><body><button id="opener">Open form</button><div id="root"></div></body></html>',
  { url: "http://localhost" },
);
global.window = dom.window;
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = appRequire("react");
const { createRoot } = appRequire("react-dom/client");
function load(file) {
  const output = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", output)(
    (name) =>
      name === "@/lib/portal"
        ? {}
        : name === "next/image"
          ? () => null
          : appRequire(name),
    module,
    module.exports,
  );
  return module.exports;
}
const { Modal } = load("frontend/src/components/ui.tsx");
const { isParticipantRoute } = load("frontend/src/lib/routes.ts");
async function main() {
  assert.equal(isParticipantRoute("/participants"), false);
  assert.equal(isParticipantRoute("/participant/reports/123"), true);
  assert.equal(isParticipantRoute("/participant"), true);
  const root = createRoot(document.getElementById("root"));
  const opener = document.getElementById("opener");
  opener.focus();
  let update,
    closed = 0;
  function Form() {
    const [value, setValue] = React.useState("");
    update = setValue;
    return React.createElement(
      Modal,
      {
        title: "Create trial",
        onClose: () => {
          closed++;
        },
      },
      React.createElement("input", {
        "aria-label": "Trial name",
        value,
        onChange: (e) => setValue(e.target.value),
      }),
    );
  }
  await React.act(async () => {
    root.render(React.createElement(Form));
  });
  const input = document.querySelector("input");
  input.focus();
  for (const value of ["S", "St", "Study A"]) {
    await React.act(async () => update(value));
    assert.equal(
      document.activeElement,
      input,
      "Typing must keep focus in the input",
    );
    assert.equal(input.value, value);
  }
  await React.act(async () =>
    document.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  assert.equal(closed, 1, "Escape uses current close handler");
  await React.act(async () => root.unmount());
  assert.equal(document.activeElement, opener, "Closing restores the opener");
  console.log(
    "PASS: participant/staff route boundaries, modal typing focus, Escape and focus restoration",
  );
  dom.window.close();
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
