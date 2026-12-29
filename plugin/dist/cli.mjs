#!/usr/bin/env node
import {
  main
} from "./chunk-32IDBK5X.mjs";
import "./chunk-O2BSCTAA.mjs";
import "./chunk-AVGWE7OK.mjs";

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
