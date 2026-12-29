#!/usr/bin/env node
import {
  main
} from "./chunk-BMIKL5GK.mjs";
import "./chunk-VZYYPQ2E.mjs";
import "./chunk-QFFDL5TU.mjs";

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
