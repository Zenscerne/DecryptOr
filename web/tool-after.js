"use strict";
{
  const name = Object.keys(module.exports).find(k => k.endsWith("Tool"));
  ReactDOM.createRoot(document.getElementById("tool")).render(React.createElement(module.exports[name]));
}
