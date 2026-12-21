raw: 307672
gzip: 74960

Traditional Chinese (Taiwan) and the newly extracted English interface strings ship together so the language picker works offline, without a new network request or runtime dependency. Both tables share short ids and omit translator notes. Measured against c2e4d7bfe: +307,672 raw and +74,960 gzip bytes, including the setting labels and searchable feature metadata.
