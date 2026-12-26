#!/usr/bin/env node
import {
  main
} from "./chunk-PIB6IZEG.mjs";
import "./chunk-V3ZO6KMS.mjs";
import "./chunk-CC2F4ZGC.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
