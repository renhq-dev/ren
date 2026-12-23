process.on("message", (message) => {
  if (message?.type !== "ren_frame") return;
  process.send?.(message);
});
