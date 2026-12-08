## Deprecations

### HareScript payment provider drivers
Payment providers should move to a JS driver. The HareScript drivers `wrd:mollie`, `wrd:multisafepay`, `wrd:pay_nl`,
`wrd:buckaroo` and `wrd:test` are deprecated. Use a payment provider registered by a module under `paymentProviders` in
its `moduledefinition.yml` instead, eg. from the `psp_mollie` or `psp_pay_nl` modules, or `platform:test` instead of
`wrd:test`. `wrd:external` is not affected.

`wh deprecationscan` (and the weekly deprecation check on the dashboard) now lists the WRD payment provider attributes
that still use a HareScript driver, or a driver that isn't available on the server.
