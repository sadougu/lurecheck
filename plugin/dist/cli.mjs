#!/usr/bin/env node
import {
  main
} from "./chunk-UILAP7IH.mjs";
import "./chunk-YSJ76H3E.mjs";
import "./chunk-UAR4TOPB.mjs";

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
