raw: 264000
gzip: 61500

Traditional Chinese (Taiwan) and the newly extracted English interface strings ship together so the language picker works offline, without a new network request or runtime dependency. Both tables share short ids and omit translator notes. Measured against c2e4d7bfe: +263,635 raw and +61,282 gzip bytes.
