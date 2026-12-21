raw: 306335
gzip: 74611

Traditional Chinese (Taiwan) and the newly extracted English interface strings ship together so the language picker works offline, without a new network request or runtime dependency. Both tables share short ids and omit translator notes. Measured against c2e4d7bfe: +306,335 raw and +74,611 gzip bytes, including the setting labels and searchable feature metadata.
