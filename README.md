# signalk-i2c

Signal K plugin for I2C sensors on a MacArthur HAT (or any other I2C bus on Linux), without OpenPlotter:

| Sensor | Signal K paths |
|---|---|
| BME680 / BME688 | `environment.inside.temperature`, `environment.inside.relativeHumidity`, `environment.outside.pressure`, `environment.inside.airQuality`, `environment.inside.gasResistance` |
| MPU-9250 / MPU-9255 | `navigation.attitude` (heel and trim), `navigation.headingMagnetic`, `navigation.rateOfTurn` |
| MPU-6500 | `navigation.attitude` only, this chip has **no compass** |

Boards sold as "MPU-9250/6500" can carry either chip. The plugin reads the chip ID and shows the real model in its status.

Nothing has to be compiled. The bus is read through a small Python script that uses the standard library only, so `python3` must be available where Signal K runs. The I2C device (`/dev/i2c-1`) must be readable and writable.

## Installation

    cd ~/.signalk
    npm install --allow-git=all https://github.com/Noetskal/signalk-i2c.git

Run the same command to update, and restart Signal K afterwards. In a container, for example with the [Signal K Universal Installer](https://github.com/dirkwa/signalk-universal-installer):

    podman exec -w /home/node/.signalk signalk-server npm install --allow-git=all https://github.com/Noetskal/signalk-i2c.git
    podman restart signalk-server

The container needs the I2C device: add `AddDevice=-/dev/i2c-1` above `=== END USER ADDITIONS ===` in `~/.config/containers/systemd/signalk-server.container`. The user that runs the container must be in the group `i2c`.

Then enable **I2C sensors** in the plugin configuration of Signal K.

## Setup

The plugin configuration shows a panel with live values, heel and trim, a compass and all settings. Enable the plugin first, the buttons need a running sensor.

1. Set **Sensor axis to the bow** and **Sensor axis up** and save. The drawing under **Sensor position** shows how the arrows printed on the board must point.
2. While the boat lies level, press **Set level now**.
3. MPU-9250 only: in calm water, press **Calibrate now** and motor slowly through a bit more than one full circle. The ring turns green for every direction that is covered. When the circle is complete, the result is saved and the panel shows how good it is.
4. MPU-9250 only: nothing to do for the rest of the heading error. While the boat is under way, the plugin compares the compass with GPS and sets the **Heading correction** by itself.

### Correction with GPS

GPS shows where the boat moves, not where it points. Current and leeway lie in between. The plugin separates them by comparing straight stretches in roughly opposite directions, for example the way out and the way back. It needs about 30 seconds in each direction within one hour, at more than 3 knots. The first result is used at once, later ones are averaged in. If current or boat speed differ a lot between both directions, the result is less accurate or is discarded.

Signal K must provide `navigation.position`, `navigation.courseOverGroundTrue` and `navigation.speedOverGround`. The magnetic variation comes from the World Magnetic Model. The compass must be calibrated first. Switch off **Correct with GPS** to set the correction by hand.

Repeat step 3 when the sensor is moved or when metal or loudspeakers near it change. If you change the sensor axes or the level, calibrate the compass again.

## Limits

- The calibration removes constant magnetic offsets (hard iron). The offset along the vertical axis cannot be found by turning on the water, so the heading error grows with heel.
- `airQuality` is a comparison, not an official index: 1 means as clean as the cleanest air of the last days. It cannot tell gases apart. The first value appears 30 minutes after each start, and it becomes meaningful after a few days. Humidity affects it too.
- **`airQuality` is no gas alarm.** It does not replace a detector for carbon monoxide or LPG.
- The gas sensor has to be heated. To keep the temperature reading clean, this happens only once a minute, after the other values are taken. It can be switched off.
- Not a certified heading sensor. Do not rely on it alone, and do not steer an autopilot with it.

License: MIT
