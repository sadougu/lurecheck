#!/usr/bin/env node
import {
  main
} from "./chunk-4Z45VDAC.mjs";
import "./chunk-JCHPFABM.mjs";
import "./chunk-K7222DOK.mjs";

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
