#!/usr/bin/env node
import {
  main
} from "./chunk-3W4CHBAD.mjs";
import "./chunk-TLDNRBAS.mjs";
import "./chunk-T2RFZKFT.mjs";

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
