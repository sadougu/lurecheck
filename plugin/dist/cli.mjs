#!/usr/bin/env node
import {
  main
} from "./chunk-OAKYJJ6F.mjs";
import "./chunk-GBLETHDG.mjs";
import "./chunk-6FW7WYE4.mjs";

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
