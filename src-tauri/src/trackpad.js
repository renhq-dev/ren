(type, scale, clientX, clientY) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  document
    .elementFromPoint(clientX, clientY)
    ?.dispatchEvent(Object.assign(event, { scale, clientX, clientY }));
}
