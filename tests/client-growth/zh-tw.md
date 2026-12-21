raw: 308988
gzip: 75415

Traditional Chinese (Taiwan) and the newly extracted English interface strings ship together so the language picker works offline, without a new network request or runtime dependency. Both tables share short ids and omit translator notes. Measured against c2e4d7bfe: +308,988 raw and +75,415 gzip bytes, including the setting labels and searchable feature metadata.
