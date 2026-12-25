/*
 * The reports the product has (WP-60). Each module registers its own when its `./reports` file is
 * imported; this list is what imports them. The web app keeps the same list (a test compares them):
 * a report the web app lists must be one the worker can make a file of. A module that brings a
 * report adds its line here and there.
 */
import '@solarhr/module-reports';
import '@solarhr/module-attendance/reports';
import '@solarhr/module-leave/reports';
import '@solarhr/module-offboarding/reports';
import '@solarhr/module-org/reports';
import '@solarhr/module-payroll-outputs/reports';
import '@solarhr/module-payroll-run/reports';
import '@solarhr/module-people/reports';
import '@solarhr/module-statutory/reports';
