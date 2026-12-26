#!/usr/bin/env node
import {
  main
} from "./chunk-EEJL2JUD.mjs";
import "./chunk-A3J6TJ3S.mjs";
import "./chunk-EJUCMQON.mjs";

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
