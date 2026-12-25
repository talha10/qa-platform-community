# Example finding · product image

This is a human-readable excerpt of the [synthetic JSON export](fixture-report.json). It shows one finding, not the full inventory.

| Field | Observed value |
| --- | --- |
| Audit | Completed, exact URL |
| Target | `http://127.0.0.1:13100/products` |
| Modules selected | Browser health, HTML SEO, broken links and axe accessibility |
| Rule and severity | `axe-image-alt` · critical |
| Evidence | One image lacks alternative text. The run's Evidence tab contains an axe summary. |

## Reproduction and follow-up

Open the synthetic product page and inspect the product image. The default fixture omits its `alt` attribute. Run an exact-URL audit with accessibility selected and confirm the rule ID. The fixture source contains both the defective image and a corrected variant.

For a meaningful product image, supply a concise text alternative that conveys its purpose. Rerun with the same page and browser profile, then confirm that this rule clears without suppressing other findings. See [the axe rule](https://dequeuniversity.com/rules/axe/4.14/image-alt?application=playwright).

The source export was reduced to the run outcome, scope, selected modules and one finding. It contains no session, tenant IDs, absolute filesystem paths or raw artifacts.
