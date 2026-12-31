## Status upload
If your server uploads its status to other servers (the `statusupload` receivers in the `system:config` WRD schema), the
report now also contains the server's DTAP stage, as `dtapstage`: `development`, `test`, `acceptance` or `production`.
It's sent to every receiver, whichever additional `reports` are enabled for it.
