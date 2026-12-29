#!/usr/bin/env node
import {
  main
} from "./chunk-Y7MR6HCD.mjs";
import "./chunk-QMQLUSEO.mjs";
import "./chunk-UG6HPBNJ.mjs";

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
