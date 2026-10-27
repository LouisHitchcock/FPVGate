# Native old/new compatibility matrix

Use immutable source snapshots with normal repository-shaped multipilot/src and lib/C5LINK folders. Run from this directory:

```sh
python matrix.py --old-c5 /path/to/old-c5 --old-s3 /path/to/old-s3 --new-c5 /path/to/new-c5 --new-s3 /path/to/new-s3 --output-dir /path/to/scratch-results
```

Each case gets its own source copies, compiler log, test log, CSV files and SHA256 manifests. Old/old compiles normally; new/old, old/new and new/new compile with the diagnostic flag. Only new/new requires negotiated timing and0us USB/S3 pass differences. Feature getters are compiled only when the S3 header contains the timing API; old S3 headers remain supported.

By default both fallback cases must produce byte-identical passes.csv, peaks.csv and summary.csv to old/old. For the current diagnostic history-anchoring design, explicitly add `--allow-diagnostic-usb-history`: new-C5/old-S3 may then change USB history rows while S3 history, all pass records and summary remain identical. USB poll identities must remain identical. The raw exact comparison, row differences and timestamp-change counts are always preserved in matrix-result.json/report. This exception does not apply to old-C5/new-S3 or to shipping flag-off behavior.

The runner only copies/compiles host sources and fake dependencies. It performs no hardware, repository or network operations. It does not rewrite production sources or make private methods public. Its native-loop limitations are the same as the baseline harness: ideal timing and serial queues, synthetic RF profiles, no hardware/concurrency qualification.
