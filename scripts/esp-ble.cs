// WinRT BLE helper. The parent alone authenticates frames and handles gestures.
using System;

using System.Threading.Tasks;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Bluetooth.GenericAttributeProfile;
using Windows.Storage.Streams;
using Windows.Foundation;

class EspBle {
    static readonly Guid Service = new Guid("f47d1e00-7a4b-4c9a-9e2e-00facecafe01");
    static readonly Guid Link = new Guid("f47d1e03-7a4b-4c9a-9e2e-00facecafe01");

    static async Task<T> Wait<T>(IAsyncOperation<T> op) {
        var done = new TaskCompletionSource<bool>();
        op.Completed = (o, status) => done.TrySetResult(true);
        await done.Task;
        return op.GetResults();
    }

    static async Task<ulong> Find() {
        var found = new TaskCompletionSource<ulong>();
        var watcher = new BluetoothLEAdvertisementWatcher();
        watcher.ScanningMode = BluetoothLEScanningMode.Active;
        watcher.Received += (src, ev) => {
            if (ev.Advertisement.ServiceUuids.Contains(Service))
                found.TrySetResult(ev.BluetoothAddress);
        };
        watcher.Stopped += (src, ev) => found.TrySetResult(0);
        watcher.Start();
        try {
            await Task.WhenAny(found.Task,Task.Delay(12000));
            return found.Task.IsCompleted ? found.Task.Result : 0;
        } finally { watcher.Stop(); }
    }

    // Returns null when the board has no such service.
    static async Task<GattDeviceService> Open(BluetoothLEDevice device) {
        GattDeviceServicesResult found = null;
        try { found = await Wait(device.GetGattServicesForUuidAsync(Service,BluetoothCacheMode.Uncached)); }
        catch (Exception ex) {
            // The ESP32-S3 stack (NimBLE) rejects the search by UUID: ERROR_BAD_COMMAND. The full list works.
            if (ex.HResult != unchecked((int)0x80070016)) throw;
        }
        if (found == null) found = await Wait(device.GetGattServicesAsync(BluetoothCacheMode.Uncached));
        if (found.Status != GattCommunicationStatus.Success) return null;
        GattDeviceService ours = null;
        foreach (var service in found.Services) {
            if (ours == null && service.Uuid == Service) ours = service;
            else service.Dispose();
        }
        return ours;
    }

    static async Task Run() {
        var adapter = await Wait(BluetoothAdapter.GetDefaultAsync());
        if (adapter == null || !adapter.IsCentralRoleSupported) { Console.WriteLine("NO_ADAPTER"); return; }
        Console.WriteLine("SEARCH");
        ulong address = await Find();
        if (address == 0) { Console.WriteLine("NOT_FOUND"); return; }
        Console.WriteLine("FOUND");
        using (var device = await Wait(BluetoothLEDevice.FromBluetoothAddressAsync(address))) {
            if (device == null) throw new Exception();
            using (var service = await Open(device)) {
                if (service == null) throw new Exception();
                var chars = await Wait(service.GetCharacteristicsForUuidAsync(Link,BluetoothCacheMode.Uncached));
                if (chars.Status != GattCommunicationStatus.Success || chars.Characteristics.Count == 0) {
                    Console.WriteLine("NO_LINK"); return;
                }
                var link = chars.Characteristics[0];
                Console.WriteLine("READY");
                while (true) {
                    string line = Console.ReadLine();
                    if (line == null || line == "STOP") return;
                    byte[] bytes = Convert.FromBase64String(line);
                    if (bytes.Length < 49 || bytes.Length > 512) return;
                    using (var writer = new DataWriter()) {
                        writer.WriteBytes(bytes);
                        if (await Wait(link.WriteValueAsync(writer.DetachBuffer(),GattWriteOption.WriteWithResponse)) != GattCommunicationStatus.Success)
                            throw new Exception();
                    }
                    var read = await Wait(link.ReadValueAsync(BluetoothCacheMode.Uncached));
                    if (read.Status != GattCommunicationStatus.Success) throw new Exception();
                    var result = new byte[read.Value.Length];
                    using (var reader = DataReader.FromBuffer(read.Value)) reader.ReadBytes(result);
                    Console.WriteLine("DATA " + Convert.ToBase64String(result));
                }
            }
        }
    }

    static void Main() {
        try { Run().GetAwaiter().GetResult(); }
        catch(Exception ex) { Console.WriteLine("FAILED " + ex.HResult); }
    }
}

