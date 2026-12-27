#!/usr/bin/env node
import {
  main
} from "./chunk-TO4XD47H.mjs";
import "./chunk-RL6LV6LV.mjs";
import "./chunk-3SJ26SNC.mjs";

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
