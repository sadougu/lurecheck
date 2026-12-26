#!/usr/bin/env node
import {
  main
} from "./chunk-RCCW56UM.mjs";
import "./chunk-QTFOND3W.mjs";
import "./chunk-K7YVSSVU.mjs";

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
