---
name: ci-node-version
description: CI uses the newest LTS Node, so it can fail where the local Node passes
metadata:
  type: reference
---

`verify.yml` and `release.yml` set `node-version: 'lts/*'`. CI can fail where the local Node passes. Compare the two Node versions before you change code.
