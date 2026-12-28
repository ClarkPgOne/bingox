# Mobile touch checks

Run `npm run test:touch` from the workspace root with Playwright's Chromium and WebKit installed. The command builds the playground, starts a loopback Vite preview and runs both engines in sequence. Both engines must match the locked Playwright build. Each engine prints its version when its checks pass.

Run `npm run test:mobile` for the focused mobile compatibility smoke. It uses the pinned Pixel 5 and iPhone 13 browser profiles in both mount and hydration modes. The check covers composition input, a resized visual viewport that represents the space taken by a virtual keyboard, portrait-to-landscape rotation, focused-field reachability and form reset. Viewport resizing is a browser emulation check and does not replace a physical device keyboard test.

To test a running local playground without rebuilding, pass its base URL directly to the script.

```sh
BINGO_TEST_URL=http://127.0.0.1:5173 node scripts/touch-smoke.mjs
```

The script accepts HTTP or HTTPS on `localhost`, `127.0.0.1` or `[::1]`. It opens the examples route, blocks cross-origin page requests and leaves a supplied server running.

## Coverage

The test enables mobile viewport handling and touch input in fresh browser contexts. It uses Playwright's Pixel 5 and iPhone 13 user agents with the same viewport sizes and device scale factor of 2. It checks for touch events on buttons and inputs, keeps a focused field visible after a reduced visual viewport simulates a software keyboard, and verifies portrait and landscape resize events. It fails on page errors, console errors or horizontal overflow in the tested layouts. The reduced viewport is an automation proxy and does not reproduce a physical keyboard.

| Viewport in CSS pixels | Interaction                                                                                     | Expected result                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 390 × 844              | Clear the name, tap the field and type `Ada`. Open Cart and replace Notebook quantity with `2`. | The greeting updates while focus stays in the field. The total changes from $23 to $32 with free shipping. |
| 844 × 390              | Resize the same page to landscape, reverse the cart and add a pencil.                           | The original notebook input moves to the second row with quantity 2. The new total is $34.                 |
| 320 × 740              | Remove the reordered notebook, ink pen and pencil, then reset.                                  | Totals fall to $13, $5 and $0. Reverse disables for one item. Reset restores $23 and quantity 1.           |

## Input method regression tests

Run `npm run test:interactions` from the installed checkout. The suite mounts and hydrates a compiled editor in Chromium, Firefox and WebKit. It replays explicit and implicit composition, attempts submission during preedit, commits the completed value, and checks currency validation when blur comes before or after composition end. The Chromium run also sends preedit updates, a commit and a cancellation through the browser input protocol. The event replay checks refocusing a field whose keyboard closed without a composition end event. It checks trusted preedit input and the final submitted value. The protocol may mark the final composition event as untrusted.

The 1.3 suite also checks a delayed limit change against number and money inputs. Enter, a submit click and `requestSubmit()` must respect the updated limit. The suite checks form reset, separate form ownership and unsafe integer handling in both mount and hydration modes.

Run `npm run test:delivery` to exercise the packed order editor during [deferred hydration](server.md#replay-interactions-while-loading). The test starts composition while the import is pending. It checks that an unfinished note stays out of storage and blocks submission, then verifies that the confirmed note is sent once.

These tests use a narrow desktop browser viewport and synthetic events or browser input commands. They do not choose candidates from a mobile operating system keyboard.

## Physical validation

These results describe desktop browser emulation. Playwright sends touch taps and keyboard events. The viewport change exercises responsive layout. It does not reproduce a physical rotation, software keyboard, IME composition, browser chrome, safe areas or a device's CPU, memory and display timing.

Before reporting device support, repeat the flows on real Android Chrome and iOS Safari. Check numeric keyboard entry, paste and composition, rotation with the keyboard open, scrolling to the focused field and reachability of the remove buttons. Record the device model, OS, browser version and any failures separately. This script produces no physical-device performance, memory or FPS measurements.

### Device checklist for 1.8.0

Physical keyboard checks for **BingoX 1.8.0** remain pending on Android Chrome and iOS Safari. The earlier 1.2.0 and 1.7.0 hardware checks also remain unverified. Keep each row pending until a person performs it on hardware. Use disposable data and test both a newly mounted form and a hydrated editor. Record each run separately using the template below. Avoid logging entered text or personal data.

| Step                                                                                                                                                                   | Expected result                                                                                                                           | Android Chrome | iOS Safari |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ---------- |
| Select a phonetic keyboard. In the order note, type a multi-syllable word, change the highlighted candidate and try to submit before confirming it.                    | No stale order is sent while composition remains active. If the keyboard accepts a candidate first, only the finished text may be saved.  | Pending        | Pending    |
| Confirm a candidate, then press Save immediately. Repeat with the keyboard action key.                                                                                 | The submitted note matches the visible text exactly once. A keyboard action that only confirms a candidate does not create a second save. | Pending        | Pending    |
| Cancel composition, clear the field and enter a different word. Paste text and change focus.                                                                           | Canceled text stays out of the saved note. The new value survives blur and save.                                                          | Pending        | Pending    |
| Enter a decimal in the price field. Move focus while composing, then repeat after confirming. Try an incomplete decimal.                                               | Valid amounts display once in the configured currency. Incomplete input remains editable and cannot be saved.                             | Pending        | Pending    |
| Rotate with the keyboard open. Scroll to the active field, change the keyboard or language and continue typing. Switch accounts while an edit is waiting, then return. | Controls remain reachable. No pending write lands in the other account.                                                                   | Pending        | Pending    |

### Hardware evidence

Keep one record per device, case and render mode. Mark a row as passed on a platform only after both render modes pass there. If a keyboard commits input during a switch, check that the final text appears only in the original record.

```text
Build and commit
Device model and OS version
Browser and version
Keyboard, version and language
Case number
Mode (mount or hydration)
Result (pass, fail or pending)
Unexpected event order and reproduction steps
```
