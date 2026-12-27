#!/usr/bin/env node
import {
  main
} from "./chunk-INCHGJ5T.mjs";
import "./chunk-CPO6Y747.mjs";
import "./chunk-C3QGIY7R.mjs";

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
