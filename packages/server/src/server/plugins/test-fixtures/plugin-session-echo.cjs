process.on("message", (message) => {
  if (message?.type !== "openkals_frame") return;
  process.send?.(message);
});
