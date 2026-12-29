#!/usr/bin/env node
import {
  main
} from "./chunk-ESP624HC.mjs";
import "./chunk-72J4L7Y2.mjs";
import "./chunk-BXHNW465.mjs";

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
