#!/usr/bin/env node
import {
  main
} from "./chunk-OA6OMG4Y.mjs";
import "./chunk-RABK4ESI.mjs";
import "./chunk-FS6TWHOT.mjs";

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
