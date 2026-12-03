const { app, BrowserWindow } = require("electron");
const { setupRendererPaintWatchdog } = require("../dist/window/paint-watchdog/index.js");

// A hidden, isolated real BrowserWindow exercises Electron's actual close order.
// No daemon, renderer server, network request, or application profile is involved.
if (process.platform === "darwin") {
  app.setActivationPolicy("accessory");
}
app.setPath("userData", process.env.OPENKALS_PAINT_WATCHDOG_USER_DATA);
app.on("window-all-closed", () => {});
process.on("uncaughtException", (error) => {
  console.error("FAIL uncaught exception after BrowserWindow close", error);
  app.exit(1);
});
process.on("unhandledRejection", (error) => {
  console.error("FAIL unhandled rejection after BrowserWindow close", error);
  app.exit(1);
});

void (async () => {
  await app.whenReady();
  app.dock?.hide();
  const window = new BrowserWindow({ show: false, skipTaskbar: true });
  setupRendererPaintWatchdog(window);
  await window.loadURL("data:text/html,<html><body><div id='root'>Painted</div></body></html>");
  const closed = new Promise((resolve) => window.once("closed", resolve));
  window.close();
  await closed;
  await new Promise((resolve) => setTimeout(resolve, 50));
  console.log("PASS real BrowserWindow closed without an uncaught paint-watchdog error");
  app.exit(0);
})().catch((error) => {
  console.error("FAIL real BrowserWindow close harness", error);
  app.exit(1);
});
