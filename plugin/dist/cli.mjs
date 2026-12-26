#!/usr/bin/env node
import {
  main
} from "./chunk-CABTK2PO.mjs";
import "./chunk-SJI4MY2T.mjs";
import "./chunk-A5JI6Y7T.mjs";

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
