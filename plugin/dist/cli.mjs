#!/usr/bin/env node
import {
  main
} from "./chunk-L2E37MOI.mjs";
import "./chunk-6S3W5KIU.mjs";
import "./chunk-UN32BREC.mjs";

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
