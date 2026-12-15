# ⚙ 10-Piston Steam Engine (Memory & GPU)

XTRUCTURE visualizes **RAM**, **GPU VRAM**, and **Memory Limit** as three live 10-cylinder cutaway steam engines.

## What each engine measures
| Engine | Meaning | What happens when full |
| :--- | :--- | :--- |
| **RAM** | Physical system memory used by active apps | Above 85–90%, the OS swaps memory to disk (page file), making the machine feel sluggish. |
| **GPU VRAM** | Dedicated graphics card memory (not compute speed) | Local AI models (Ollama) spill into slower system RAM; 3D/video apps stutter. |
| **Memory Limit** | Windows commit charge (RAM + page file) | At 100%, programs fail to allocate memory or crash. |

## Reading the machine
- **10 pistons = 10% per cylinder:** At `70%`, **7 of 10 pistons** actively pump in a staggered crankshaft wave while **3 stay parked** at idle.
- **Flywheel RPM & exhaust steam:** Higher memory usage, GPU compute load (`%`), and GPU temperature (`°C`) spin the brass flywheel faster and vent denser steam puffs.
- **Thermal color zones:**
  - **Cool Cyan (`0–69%`):** Healthy headroom.
  - **Warm Amber (`70–89%`):** Heavy load; faster RPM and warm steam.
  - **Redline (`90–100%`, cylinders 9–10):** Dashed redline zone; fires a desktop notification.
- **⚠ Steam overflow banner:** Shown when a local Ollama model exceeds free GPU VRAM and spills layers onto the CPU. Click **Unload** to reclaim VRAM and RAM immediately.
- **Alternative visualizers:** Use the top-right toggle in Memory & GPU to switch between **⚙ Steam Engine**, **📊 Gauges**, and **🧪 Tanks**.
