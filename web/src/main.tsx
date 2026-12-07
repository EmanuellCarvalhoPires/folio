import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/index.css";
import App from "./App";
import { TitleBar, isTauriApp } from "./components/TitleBar";

const inTauri = isTauriApp();
if (inTauri) document.documentElement.classList.add("has-titlebar");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {inTauri && <TitleBar />}
    <App />
  </React.StrictMode>
);
