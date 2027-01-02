# Keyboard and focus

Exercise `/?design&specimen=focus-rings` and `/?design&specimen=live-announcements`.

## Focus ownership

One physical Enter must never trigger two decisions. A repeat can land on a replacement prompt, the next row, a newly armed action or a terminal after focus returns. Latch with `ignoreHeldKey` or `blockRepeatedEnter` until keyup. A debounce can expire mid-press. Focus a neutral heading or group when replacing a prompt.

Track ownership through pending work, failures, removal and drill-back. A native disabled toggle can drop focus onto the body. Keep blocked controls focusable with a guarded `aria-disabled` or hand focus to an owned neighbor via `createListFocusPreserve` or `createRailReturn`. Never reclaim focus once the user has moved elsewhere.

## Widget choice

Use a listbox for simple choices, a menu for actions and a dialog for a popover mixing search, tabs or status with choices. Reflect that choice on the trigger. Enable nearest-edge reveal for roving focus. Portal menus opened inside a modal into that dialog so Tab and Escape stay in its scope. In a file tree the folder owns its expanded branch.

## Modality and announcements

- An iPad hardware keyboard needs instant transitions and reliable focus return even with a coarse pointer. Touch shouldn't summon the software keyboard unnecessarily. Reset intent on pointer input and submit settlement.
- Match logical keys for Mod and physical codes for Option. Guard both shortcuts and intent tracking during IME composition. WebKit can report key code 229.
- Let Escape dismiss one layer per press, starting with the tooltip, then armed confirmation, then popover. Give a dialog's drill-in a chance to step back before closing.
- Announce suggestions and results through the mounted polite region. Keep critical information available without a tooltip.

## Focus rings

Show focus immediately. Use a 2px ring with 2px clearance in open space. Inset where a neighbor or clipped edge would collide. Keep tab indicators clear and preserve a system Highlight fallback in forced colors.

Keep the floating composer's bevel visible during focus. Frame full-bleed reading panes above fades, inside rounded corners. On the timeline frame only the visible band between top bar and composer.

## Reading and non-drag alternatives

- Give reading and warning scrollers a named focusable region. Account for floating notices, search and jump controls in scroll padding and `searchViewport()` so matches and focus land fully in view.
- While a terminal owns Tab or Escape, show the exit chord (`Ctrl+Shift+Esc` or `F6`) on fine pointers and whenever the keyboard is used.
- Pair drag gestures with both a keyboard path and a single-pointer alternative, including reorder, resize, dismissal and media pan or zoom.
