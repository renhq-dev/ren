export function createPressToggle(open: () => boolean) {
  let openAtPress = false;
  return {
    press: () => {
      openAtPress = open();
    },
    closes: (e?: MouseEvent): boolean => {
      const closes = openAtPress && Boolean(e?.detail);
      openAtPress = false;
      return closes;
    },
  };
}
