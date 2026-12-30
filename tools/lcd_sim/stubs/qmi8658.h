// Host stub for lib/QMI8658/qmi8658.h.
// The simulator never reports a ready IMU, so portrait auto-rotate is inert.
#pragma once

class Qmi8658 {
public:
    bool begin() { return false; }
    bool isReady() const { return false; }
    bool readAccelGyro(float &ax, float &ay, float &az, float &gx, float &gy,
                       float &gz) {
        ax = ay = az = gx = gy = gz = 0.0f;
        return false;
    }
    void powerDown() {}
};
