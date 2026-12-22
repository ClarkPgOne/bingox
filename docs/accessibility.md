# Accessibility audit

BingoX keeps accessibility behavior in the application and browser layers. The runtime updates the DOM without changing the native keyboard model, while the compiler leaves ARIA attributes and labels as authored. The playground and the large-form example provide the release fixtures for the audit.

## Automated check

Run the audit from the repository root.

```sh
npm run test:accessibility
```

The command builds the playground, starts a loopback preview and runs the same checks in the pinned Chromium, Firefox and WebKit engines. Set `BINGO_TEST_ENGINE` to run one engine while investigating a failure. Set `BINGO_TEST_URL` to reuse a running loopback preview.

```sh
BINGO_TEST_ENGINE=firefox npm run test:accessibility
BINGO_TEST_URL=http://127.0.0.1:5173 npm run test:accessibility
```

The audit checks the following behavior.

- Tab moves through the primary navigation and example controls in DOM order.
- A focused input remains focused after a reactive update and remains visible after a narrow viewport resize.
- The update log exposes a polite live region.
- An asynchronous save exposes and then clears `aria-busy`.
- The large form exposes accessible names, links descriptions, updates `aria-invalid`, and moves focus to the next invalid field.
- The desktop and 390px or 320px layouts have no horizontal overflow in the tested regions.

The script writes the engine versions and pass status to `test-results/accessibility.json`. The report is ignored because it depends on the local operating system and browser execution.

## Limits

The audit checks browser semantics and automation fixtures. It does not replace a screen-reader review, a physical keyboard check, or the real Android Chrome and iOS Safari input-method validation described in [mobile validation](mobile.md#physical-validation). Those checks require a human and real hardware.
