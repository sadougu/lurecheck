#!/usr/bin/env node
import {
  main
} from "./chunk-3BIHG7VA.mjs";
import "./chunk-GLGL6PU6.mjs";
import "./chunk-HG3YMNGM.mjs";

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
