#!/usr/bin/env node
import {
  main
} from "./chunk-TBE55UPH.mjs";
import "./chunk-WW4U53S2.mjs";
import "./chunk-GNN55GQ7.mjs";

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
