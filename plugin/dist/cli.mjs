#!/usr/bin/env node
import {
  main
} from "./chunk-HVCKCK5U.mjs";
import "./chunk-HS7EQF2T.mjs";
import "./chunk-HW4XJESL.mjs";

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
