raw: 308787
gzip: 75323

Traditional Chinese (Taiwan) and the newly extracted English interface strings ship together so the language picker works offline, without a new network request or runtime dependency. Both tables share short ids and omit translator notes. Measured against c2e4d7bfe: +308,787 raw and +75,323 gzip bytes, including the setting labels and searchable feature metadata.
