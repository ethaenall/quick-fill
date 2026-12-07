// Synthetic Outlook-shaped Automation objects for exercising the real Windows
// IDispatch marshaller. No Office assemblies or mail profiles are referenced.
using System;
using System.Runtime.InteropServices;

[assembly: ComVisible(true)]
[assembly: ClassInterface(ClassInterfaceType.AutoDispatch)]
namespace QuickFillTest {
    public static class Server {
        [DllImport("oleaut32.dll", PreserveSig=false)]
        private static extern void RegisterActiveObject([MarshalAs(UnmanagedType.IUnknown)] object app, ref Guid id, uint flags, out uint cookie);
        [DllImport("oleaut32.dll", PreserveSig=false)]
        private static extern void RevokeActiveObject(uint cookie, IntPtr reserved);
        public static uint Start() {
            Guid id = new Guid("e97dad24-c2df-452f-85bc-21e8f60eac1a");
            uint cookie;
            RegisterActiveObject(new MailApp(), ref id, 0, out cookie);
            return cookie;
        }
        public static void Stop(uint cookie) { RevokeActiveObject(cookie, IntPtr.Zero); }
    }
    public class MailApp {
        public object Session { [return:MarshalAs(UnmanagedType.IDispatch)] get { return new MailSession(); } }
    }
    public class MailSession {
        public object Accounts { [return:MarshalAs(UnmanagedType.IDispatch)] get { return new Accounts(); } }
    }
    public class Accounts {
        public int Count { get { return 1; } }
        [return:MarshalAs(UnmanagedType.IDispatch)]
        public object Item(int i) { if (i != 1) throw new ArgumentException(); return new Account(); }
    }
    public class Account {
        public int AccountType { get { return 1; } }
        public string SmtpAddress { get { return "quickfill.synthetic@gmail.com"; } }
        public object DeliveryStore { [return:MarshalAs(UnmanagedType.IDispatch)] get { return new Store(); } }
    }
    public class Store {
        public string StoreID { get { return "fixture-store"; } }
        [return:MarshalAs(UnmanagedType.IDispatch)]
        public object GetDefaultFolder(int type) { if (type != 6) throw new ArgumentException(); return new Inbox(); }
    }
    public class Inbox {
        public string StoreID { get { return "fixture-store"; } }
        public object Items { [return:MarshalAs(UnmanagedType.IDispatch)] get { return new Items(); } }
    }
    public class Items {
        private bool sorted;
        public void Sort(string property, bool descending) {
            if (property != "[ReceivedTime]" || !descending) throw new ArgumentException();
            sorted = true;
        }
        public int Count { get { return 1; } }
        [return:MarshalAs(UnmanagedType.IDispatch)]
        public object Item(int i) {
            if (!sorted || i != 1) throw new ArgumentException();
            return new Message();
        }
    }
    public class Message {
        public int Class { get { return 43; } }
        public string Subject { get { return "Temporary PIN"; } }
        public int Size { get { return 1500; } }
        public string SenderEmailType { get { return "SMTP"; } }
        public string SenderEmailAddress { get { return "admissions@fixture.edu"; } }
        public string Body { get { return "Your temporary PIN is 054719823\n@admissions.fixture.edu #054719823"; } }
        public object PropertyAccessor { [return:MarshalAs(UnmanagedType.IDispatch)] get { return new Properties(); } }
    }
    public class Properties {
        public DateTime GetProperty(string name) {
            if (name != "http://schemas.microsoft.com/mapi/proptag/0x0E060040") throw new ArgumentException();
            return DateTime.UtcNow.AddSeconds(-3);
        }
    }
}
