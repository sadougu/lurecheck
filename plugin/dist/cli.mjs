#!/usr/bin/env node
import {
  main
} from "./chunk-2ETAXXS7.mjs";
import "./chunk-AGYFEB4L.mjs";
import "./chunk-N7BJ7PR5.mjs";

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
