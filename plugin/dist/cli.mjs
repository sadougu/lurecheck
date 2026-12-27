#!/usr/bin/env node
import {
  main
} from "./chunk-SCFVVM5V.mjs";
import "./chunk-AQIO2FAI.mjs";
import "./chunk-5U73PXSU.mjs";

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
